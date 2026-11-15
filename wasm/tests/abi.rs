//! Drives the exported C ABI the way dist/kernels.js does and checks it against the
//! kernels called directly. Runs natively: `cargo test --manifest-path wasm/Cargo.toml`.
use kuznia_kernels::core::{self, Tables};
use kuznia_kernels::*;

fn ladder(d: usize) -> Vec<u8> {
    // Same shape as the R21 tables: two neighbours give one higher, identity on the diagonal.
    let mut m = vec![0u8; d * d];
    for i in 0..d { for j in 0..d { m[i * d + j] = if i == j { i as u8 } else { (((i + j) / 2 + 1).min(d - 1)) as u8 }; } }
    m
}

unsafe fn put(bytes: &[u8]) -> *mut u8 {
    let p = kz_alloc(bytes.len());
    std::ptr::copy_nonoverlapping(bytes.as_ptr(), p, bytes.len());
    p
}

#[test]
fn abi_matches_direct_calls() {
    let (nb, np, ns, top, cap) = (10usize, 17usize, 21usize, 3usize, 7usize);
    let t = Tables { nb, np, ns, m0: ladder(nb), m1: ladder(np - 1), m2: ladder(ns - 1) };
    let mut seed = 5u32;
    let mut rnd = |n: usize| { seed = seed.wrapping_mul(1664525).wrapping_add(1013904223); (seed >> 8) as usize % n };
    let width = top + 1;
    let codes: Vec<u32> = (0..60).map(|_| {
        let (b, p, s, l) = (rnd(nb), rnd(np), rnd(ns), rnd(18));
        (((s * np + p) * nb + b) * width + l.min(top)) as u32
    }).collect();
    let direct = core::closure(&t, &codes, top, cap, || false);
    let hit: Vec<u8> = direct.triple.iter().map(|&x| (x % 3 == 0) as u8).collect();
    let direct_away = core::away(&t, &direct, &hit, top, cap, || false).unwrap();
    unsafe {
        let (m0, m1, m2) = (put(&t.m0), put(&t.m1), put(&t.m2));
        kz_tables(nb, np, ns, m0, m1, m2);
        kz_free(m0, t.m0.len()); kz_free(m1, t.m1.len()); kz_free(m2, t.m2.len());
        let bytes: Vec<u8> = codes.iter().flat_map(|c| c.to_le_bytes()).collect();
        let items = put(&bytes);
        assert_eq!(items as usize % 8, 0, "kz_alloc is 8-byte aligned");
        assert_eq!(kz_closure(items as *const u32, codes.len(), top, cap, f64::INFINITY), 1);
        kz_free(items, bytes.len());
        let field = |f: u32| std::slice::from_raw_parts(kz_closure_ptr(f) as *const i32, kz_closure_len(f)).to_vec();
        assert_eq!(std::slice::from_raw_parts(kz_closure_ptr(0), kz_closure_len(0)), &direct.best[..]);
        for (f, v) in [(1, &direct.base), (2, &direct.prefix), (3, &direct.suffix), (4, &direct.level), (5, &direct.cost), (6, &direct.triple), (7, &direct.known)] {
            assert_eq!(&field(f), v, "field {f}");
        }
        assert_eq!(kz_closure_exact(), direct.exact);
        assert_eq!(kz_closure_full(), 1);
        let h = put(&hit);
        assert_eq!(kz_away(h, top + 1, cap, f64::INFINITY), 2, "a different top is refused");
        assert_eq!(kz_away(h, top, cap, f64::INFINITY), 1);
        assert_eq!(std::slice::from_raw_parts(kz_away_ptr(), kz_away_len()), &direct_away[..]);
        assert_eq!(kz_away(h, top, cap, -1.0), 0, "an expired deadline stops away()");
        kz_free(h, hit.len());
        // An expired deadline leaves an incomplete closure.
        let items = put(&bytes);
        assert_eq!(kz_closure(items as *const u32, codes.len(), top, cap, -1.0), 1);
        kz_free(items, bytes.len());
        assert_eq!(kz_closure_full(), 0);
    }
}

#[test]
fn long_search_through_the_abi() {
    use kuznia_kernels::long::{self, Item, Target, Tree};
    // The R21 shape: two neighbours give one higher.
    let ladder = |d: usize| -> Vec<u8> { (0..d * d).map(|k| { let (i, j) = (k / d, k % d); if i == j { i as u8 } else { ((i + j + 3) / 2).min(d - 1) as u8 } }).collect() };
    let (nb, np, ns) = (4usize, 11usize, 11usize);
    let t = Tables { nb, np, ns, m0: ladder(nb), m1: ladder(np - 1), m2: ladder(ns - 1) };
    let mut seed = 3u32;
    let mut rnd = |n: usize| { seed = seed.wrapping_mul(1664525).wrapping_add(1013904223); (seed >> 8) as usize % n };
    let items: Vec<Item> = (0..36).map(|_| Item { vals: [rnd(nb) as i32, rnd(4) as i32, rnd(4) as i32], level: rnd(5) as u8 }).collect();
    let raw: Vec<u8> = items.iter().flat_map(|x| [x.vals[0], x.vals[1], x.vals[2], x.level as i32]).flat_map(|v| v.to_le_bytes()).collect();
    unsafe {
        let (m0, m1, m2) = (put(&t.m0), put(&t.m1), put(&t.m2));
        kz_tables(nb, np, ns, m0, m1, m2);
        let p = put(&raw);
        // Prefix 6 and suffix 6, any base and level, two seconds.
        let deadline = 2000.0 + std::time::Instant::now().elapsed().as_secs_f64();
        let len = kz_long(p as *const i32, items.len(), ANY, 6, 6, 0, 250, 1, 1, deadline);
        kz_free(p, raw.len());
        assert!(len > 0, "a plan");
        let order = std::slice::from_raw_parts(kz_long_ptr(), len).to_vec();
        let plan = Tree::from_postorder(&order).expect("well-formed post-order");
        assert!(long::valid(&t, &items, &Target { vals: [None, Some(6), Some(6)], min_level: 0 }, &plan));
        // Out of reach: nothing, and no time spent.
        let p = put(&raw);
        assert_eq!(kz_long(p as *const i32, items.len(), ANY, 10, 10, 0, 250, 1, 1, f64::INFINITY), 0);
        kz_free(p, raw.len());
    }
}
