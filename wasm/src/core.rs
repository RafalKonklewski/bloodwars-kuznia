//! Numeric kernels of the planner, ported 1:1 from `dist/planner.js`.
//! Every function produces exactly the same arrays as its JavaScript original,
//! including the order of settled entries, so the JS code around it is unchanged.

/// Merge tables of one slot. `m1`/`m2` are empty when the slot has no prefix/suffix.
#[derive(Clone)]
pub struct Tables {
    pub nb: usize,
    pub np: usize, // prefix values + 1 (index 0 = no prefix)
    pub ns: usize, // suffix values + 1
    pub m0: Vec<u8>,
    pub m1: Vec<u8>,
    pub m2: Vec<u8>,
}

impl Tables {
    #[inline(always)]
    fn merge_pre(&self, a: i32, b: i32) -> i32 {
        if a < 0 || b < 0 { -1 } else { self.m1[a as usize * (self.np - 1) + b as usize] as i32 }
    }
    #[inline(always)]
    fn merge_suf(&self, a: i32, b: i32) -> i32 {
        if a < 0 || b < 0 { -1 } else { self.m2[a as usize * (self.ns - 1) + b as usize] as i32 }
    }
}

/// Offsets of `merge(entry, partner)` in a `best`-shaped array, by partner value:
/// `b[base] + p[prefix + 1] + s[suffix + 1] + level`. Index 0 of `p`/`s` means "none".
/// Replaces the branches of the JS inner loops with three table reads.
struct Luts { b: Vec<usize>, p: Vec<usize>, s: Vec<usize> }

impl Luts {
    fn new(t: &Tables) -> Self { Luts { b: vec![0; t.nb], p: vec![0; t.np], s: vec![0; t.ns] } }
    #[inline(always)]
    fn fill(&mut self, t: &Tables, base: usize, pre: i32, suf: i32, width: usize) {
        let row = &t.m0[base * t.nb..(base + 1) * t.nb];
        for (slot, &merged) in self.b.iter_mut().zip(row) { *slot = merged as usize * width; }
        let stride_p = t.nb * width;
        let stride_s = t.np * stride_p;
        for (v, slot) in self.p.iter_mut().enumerate() { *slot = if v == 0 { 0 } else { (t.merge_pre(pre, v as i32 - 1) + 1) as usize * stride_p }; }
        for (v, slot) in self.s.iter_mut().enumerate() { *slot = if v == 0 { 0 } else { (t.merge_suf(suf, v as i32 - 1) + 1) as usize * stride_s }; }
    }
}

/// Output of `closure`: the same fields the JS version returns.
#[derive(Default)]
pub struct Closure {
    pub best: Vec<u8>,
    pub base: Vec<i32>,
    pub prefix: Vec<i32>,
    pub suffix: Vec<i32>,
    pub level: Vec<i32>,
    pub cost: Vec<i32>,
    pub triple: Vec<i32>,
    pub known: Vec<i32>,
    pub exact: u32,
    pub full: bool,
    /// Highest level kept; `away` must use the same one.
    pub top: usize,
}

/// Joint relaxation over (base, prefix, suffix, level). `items` are codes
/// `triple * width + min(level, top)`. `expired` is polled like `now() > end` in JS.
pub fn closure(t: &Tables, items: &[u32], top: usize, cap: usize, mut expired: impl FnMut() -> bool) -> Closure {
    let width = top + 1;
    let types = t.nb * t.np * t.ns;
    let mut best = vec![255u8; types * width];
    let mut tent = vec![255u8; types * width];
    let mut buckets: Vec<Vec<u32>> = vec![Vec::new(); cap + 2];
    for &code in items {
        let c = code as usize;
        if tent[c] > 1 { tent[c] = 1; buckets[1].push(code); }
    }
    let mut out = Closure { full: true, top, ..Default::default() };
    let mut listed = vec![0u8; types];
    // Settled entries, kept in compact local arrays for the hot loop.
    // Prefix and suffix are stored shifted by one (0 = none), as the lookup tables expect.
    let (mut d_b, mut d_l, mut d_c) = (Vec::<u16>::new(), Vec::<u8>::new(), Vec::<u8>::new());
    let (mut d_p1, mut d_s1) = (Vec::<u8>::new(), Vec::<u8>::new());
    let mut lut = Luts::new(t);
    'build: for c in 1..=cap {
        let bucket = std::mem::take(&mut buckets[c]);
        for (q, &code) in bucket.iter().enumerate() {
            if (q & 15) == 0 && expired() { out.full = false; break 'build; }
            let code = code as usize;
            if best[code] as usize <= c { continue; }
            let tt = code / width;
            let l_cur = code % width;
            let mut l = l_cur as isize;
            while l >= 0 && best[tt * width + l as usize] as usize > c { best[tt * width + l as usize] = c as u8; l -= 1; }
            if listed[tt] == 0 { listed[tt] = 1; out.known.push(tt as i32); }
            let base = tt % t.nb;
            let pre = ((tt / t.nb) % t.np) as i32 - 1;
            let suf = (tt / (t.nb * t.np)) as i32 - 1;
            d_b.push(base as u16); d_p1.push((pre + 1) as u8); d_s1.push((suf + 1) as u8); d_l.push(l_cur as u8); d_c.push(c as u8);
            out.base.push(base as i32); out.prefix.push(pre); out.suffix.push(suf);
            out.level.push(l_cur as i32); out.cost.push(c as i32); out.triple.push(tt as i32);
            // Lookup tables for this entry: partner value -> offset of the merged code.
            lut.fill(t, base, pre, suf, width);
            let room = cap - c;
            for i in 0..d_b.len() {
                let other = d_c[i] as usize;
                if other > room { break; }
                let cost = c + other;
                let bi = d_b[i] as usize;
                let lv = (l_cur.min(d_l[i] as usize) + (base == bi) as usize).min(top);
                let next = lut.b[bi] + lut.p[d_p1[i] as usize] + lut.s[d_s1[i] as usize] + lv;
                if best[next] as usize > cost && tent[next] as usize > cost {
                    tent[next] = cost as u8;
                    buckets[cost].push(next as u32);
                }
            }
        }
        out.exact = c as u32;
    }
    out.best = best;
    out
}

/// Relaxed distance from every settled entry to the target (`awayBest` in JS).
/// `hit[i]` marks entries that already satisfy the target. Returns `None` when
/// `expired` fires, exactly where the JS loop gives up.
///
/// # Panics
/// If `top` or the length of `hit` do not match `cl` (the unchecked reads rely on both).
pub fn away(t: &Tables, cl: &Closure, hit: &[u8], top: usize, depth: usize, mut expired: impl FnMut() -> bool) -> Option<Vec<u8>> {
    assert!(top == cl.top && hit.len() == cl.cost.len(), "away() needs the table built by closure()");
    let width = top + 1;
    let total = cl.cost.len();
    let mut away = vec![255u8; total];
    let mut away_best = vec![255u8; cl.best.len()];
    let settle = |away: &mut [u8], away_best: &mut [u8], i: usize, value: u8| {
        away[i] = value;
        let base = cl.triple[i] as usize * width;
        let mut l = cl.level[i];
        while l >= 0 {
            let k = base + l as usize;
            if away_best[k] > value { away_best[k] = value; }
            l -= 1;
        }
    };
    for (i, &h) in hit.iter().enumerate() { if h != 0 { settle(&mut away, &mut away_best, i, 0); } }
    // Partner fields packed for the inner loop.
    let e_b: Vec<u16> = cl.base.iter().map(|&x| x as u16).collect();
    let e_p1: Vec<u8> = cl.prefix.iter().map(|&x| (x + 1) as u8).collect();
    let e_s1: Vec<u8> = cl.suffix.iter().map(|&x| (x + 1) as u8).collect();
    let e_l: Vec<u8> = cl.level.iter().map(|&x| x as u8).collect();
    let e_c: Vec<u8> = cl.cost.iter().map(|&x| x as u8).collect();
    let mut lut = Luts::new(t);
    let mut changed = true;
    while changed {
        changed = false;
        for i in (0..total).rev() {
            if (i & 63) == 0 && expired() { return None; }
            let base = e_b[i] as usize;
            let level = e_l[i] as usize;
            let cost = e_c[i] as usize;
            let mut value = away[i] as usize;
            if cost >= depth || value == 0 { continue; }
            lut.fill(t, base, e_p1[i] as i32 - 1, e_s1[i] as i32 - 1, width);
            let room = depth - cost;
            for j in 0..total {
                let other = e_c[j] as usize;
                if other > room || other >= value { break; }
                let bj = e_b[j] as usize;
                let merged = (level.min(e_l[j] as usize) + (base == bj) as usize).min(top);
                // SAFETY: entries come from `closure` (valid types and levels <= top), so every
                // merged code is an index of `away_best`, which has the shape of `best`.
                let next = unsafe {
                    let code = lut.b.get_unchecked(bj) + lut.p.get_unchecked(*e_p1.get_unchecked(j) as usize) + lut.s.get_unchecked(*e_s1.get_unchecked(j) as usize) + merged;
                    *away_best.get_unchecked(code) as usize
                };
                if next + other < value { value = next + other; }
            }
            if value < away[i] as usize { settle(&mut away, &mut away_best, i, value as u8); changed = true; }
        }
    }
    Some(away_best)
}
