//! Replays closure/away calls recorded from the JS planner and checks that the Rust
//! kernels give byte-identical results. Usage: cargo run --release --example replay -- <dir>
use kuznia_kernels::core::{self, Tables};
use std::time::Instant;

struct Reader<'a> { b: &'a [u8], p: usize }
impl<'a> Reader<'a> {
    fn u32s(&mut self, n: usize) -> Vec<u32> { let v = (0..n).map(|i| u32::from_le_bytes(self.b[self.p + 4 * i..self.p + 4 * i + 4].try_into().unwrap())).collect(); self.p += 4 * n; v }
    fn i32s(&mut self, n: usize) -> Vec<i32> { self.u32s(n).into_iter().map(|x| x as i32).collect() }
    fn u8s(&mut self, n: usize) -> Vec<u8> { let v = self.b[self.p..self.p + n].to_vec(); self.p += n; v }
}

fn main() {
    let dir = std::env::args().nth(1).expect("dir");
    let mut files: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().path()).collect();
    files.sort();
    let (mut ok, mut aways, mut t_closure, mut t_away) = (0, 0, 0.0, 0.0);
    for f in &files {
        let b = std::fs::read(f).unwrap();
        let mut r = Reader { b: &b, p: 0 };
        let h = r.u32s(6);
        let (nb, np, ns, top, cap, n) = (h[0] as usize, h[1] as usize, h[2] as usize, h[3] as usize, h[4] as usize, h[5] as usize);
        let t = Tables { nb, np, ns, m0: r.u8s(nb * nb), m1: r.u8s((np - 1) * (np - 1)), m2: r.u8s((ns - 1) * (ns - 1)) };
        let items = r.u32s(n);
        let o = r.u32s(3);
        let (exact, total, known) = (o[0], o[1] as usize, o[2] as usize);
        let best = r.u8s(t.nb * t.np * t.ns * (top + 1));
        let fields: Vec<Vec<i32>> = (0..6).map(|_| r.i32s(total)).collect();
        let known_ref = r.i32s(known);
        let s = Instant::now();
        let c = core::closure(&t, &items, top, cap, || false);
        t_closure += s.elapsed().as_secs_f64();
        let name = f.display();
        assert!(c.full, "{name}: not full");
        assert_eq!(c.exact, exact, "{name}: exact");
        assert!(c.best == best, "{name}: best differs");
        for (k, (mine, theirs)) in [&c.base, &c.prefix, &c.suffix, &c.level, &c.cost, &c.triple].iter().zip(&fields).enumerate() {
            assert!(*mine == theirs, "{name}: entries field {k} differs (len {} vs {})", mine.len(), theirs.len());
        }
        assert!(c.known == known_ref, "{name}: known differs");
        if r.u32s(1)[0] == 1 {
            let a = r.u32s(2);
            let (depth, hits) = (a[0] as usize, a[1] as usize);
            let hit = r.u8s(hits);
            let away_ref = r.u8s(best.len());
            let s = Instant::now();
            let mine = core::away(&t, &c, &hit, top, depth, || false).expect("no deadline");
            t_away += s.elapsed().as_secs_f64();
            assert!(mine == away_ref, "{name}: away differs");
            aways += 1;
        }
        ok += 1;
    }
    println!("{ok} closures and {aways} away tables identical; Rust time: closure {:.0} ms, away {:.0} ms", t_closure * 1e3, t_away * 1e3);
}
