//! Runs the long-plan search natively on a problem written by a script:
//! `cargo run --release --example long -- problem.txt [ms] [seed] [repair]`.
//! Format (whitespace separated): nb np ns, m0 (nb²), m1 ((np-1)²), m2 ((ns-1)²),
//! n, n × (base prefix suffix level), target base prefix suffix min_level (-99 = any).
//! Prints every better plan as `plan <pieces> <ms> <post-order...>`.
use kuznia_kernels::core::Tables;
use kuznia_kernels::long::{self, Hooks, Item, Options, Target};
use std::time::Instant;

struct Clock(Instant, std::collections::BTreeMap<&'static str, (usize, usize, f64)>);
impl Hooks for Clock {
    fn now(&mut self) -> f64 { self.0.elapsed().as_secs_f64() * 1000.0 }
    fn note(&mut self, what: &'static str, ms: f64, ok: bool) {
        let e = self.1.entry(what).or_insert((0, 0, 0.0));
        e.0 += 1; e.1 += ok as usize; e.2 += ms;
    }
    fn plan(&mut self, order: &[i32]) {
        let pieces = order.iter().filter(|&&x| x >= 0).count();
        println!("plan {} {:.0} {}", pieces, self.now(), order.iter().map(|x| x.to_string()).collect::<Vec<_>>().join(" "));
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let text = std::fs::read_to_string(&args[1]).expect("problem file");
    let mut it = text.split_whitespace().map(|x| x.parse::<i64>().unwrap());
    let mut next = || it.next().unwrap();
    let (nb, np, ns) = (next() as usize, next() as usize, next() as usize);
    let mut read = |n: usize| (0..n).map(|_| next() as u8).collect::<Vec<u8>>();
    let m0 = read(nb * nb);
    let m1 = read((np - 1) * (np - 1));
    let m2 = read((ns - 1) * (ns - 1));
    let t = Tables { nb, np, ns, m0, m1, m2 };
    let mut it2 = text.split_whitespace().map(|x| x.parse::<i64>().unwrap()).skip(3 + nb * nb + (np - 1) * (np - 1) + (ns - 1) * (ns - 1));
    let mut next = || it2.next().unwrap();
    let n = next() as usize;
    let items: Vec<Item> = (0..n).map(|_| Item { vals: [next() as i32, next() as i32, next() as i32], level: next() as u8 }).collect();
    let v = |x: i64| if x == -99 { None } else { Some(x as i32) };
    let target = Target { vals: [v(next()), v(next()), v(next())], min_level: next() as u8 };
    let ms: f64 = args.get(2).map_or(15000.0, |x| x.parse().unwrap());
    let seed: u32 = args.get(3).map_or(1, |x| x.parse().unwrap());
    let repair: usize = args.get(4).map_or(12, |x| x.parse().unwrap());
    let mut clock = Clock(Instant::now(), Default::default());
    let env = |k: &str, d: f64| std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(d);
    let base = Options::default();
    let o = Options { deadline: ms, seed, step: 1, max_leaves: usize::MAX, repair,
        fresh: env("FRESH", base.fresh as f64) as u32, plateau: env("PLATEAU", base.plateau), part: env("PART", base.part), reset: env("RESET", base.reset as f64) as u32 };
    let best = long::search(&t, &items, &target, &o, &mut clock);
    let stats: Vec<String> = clock.1.iter().map(|(k, (n, ok, ms))| format!("{k}:{n}x/{ok}ok/{:.0}ms", ms)).collect();
    println!("done {} {:.0} {}", best.map_or(0, |b| b.leaves()), clock.now(), stats.join(","));
}
