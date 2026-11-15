//! Count-aware lower bound on prefix and suffix together (formerly `scarceBound`).
//! The base and the level are ignored, which only loosens it. The strongest items are
//! single pieces and may be used once each; every other item may be reused. If even this
//! relaxation cannot reach the target within `limit` ingredients, the real stock cannot
//! either.

use crate::core::Tables;
use crate::host::now;
use crate::long::{Item, Target};

pub enum Bound { NotApplicable, OutOfTime, Unreachable, Least(usize) }

pub fn bound(t: &Tables, stock: &[Item], target: &Target, limit: usize, deadline: f64) -> Bound {
    let (Some(tp), Some(ts)) = (target.vals[1], target.vals[2]) else { return Bound::NotApplicable };
    if t.np < 2 || t.ns < 2 || tp < 0 || ts < 0 { return Bound::NotApplicable; }
    let (np, ns) = (t.np - 1, t.ns - 1);
    let ps = np * ns;
    let usable: Vec<usize> = (0..stock.len()).filter(|&i| stock[i].vals[1] >= 0 && stock[i].vals[2] >= 0 && stock[i].level <= 17).collect();
    if usable.is_empty() { return Bound::Unreachable; }
    // Twelve pieces count as unique: in turn the strongest prefix and the strongest suffix.
    let mut by_prefix = usable.clone();
    by_prefix.sort_by(|&a, &b| stock[b].vals[1].cmp(&stock[a].vals[1]));
    let mut by_suffix = usable.clone();
    by_suffix.sort_by(|&a, &b| stock[b].vals[2].cmp(&stock[a].vals[2]));
    let want = 12.min(usable.len());
    let mut scarce: Vec<usize> = Vec::new();
    let mut i = 0;
    while scarce.len() < want {
        for x in [by_prefix.get(i), by_suffix.get(i)].into_iter().flatten() {
            if !scarce.contains(x) && scarce.len() < 12 { scarce.push(*x); }
        }
        i += 1;
    }
    let common: Vec<usize> = usable.iter().copied().filter(|x| !scarce.contains(x)).collect();
    let s_count = 1usize << scarce.len();
    let max = limit.min(250);
    let code = |x: &Item| x.vals[1] as usize * ns + x.vals[2] as usize;
    let join = |a: usize, b: usize| t.m1[(a / ns) * np + b / ns] as usize * ns + t.m2[(a % ns) * ns + b % ns] as usize;
    let mut plain = vec![255u8; ps];
    let mut list: Vec<usize> = Vec::new();
    let mut bucket: Vec<Vec<usize>> = vec![Vec::new(); max + 1];
    if max >= 1 { for &x in &usable { bucket[1].push(code(&stock[x])); } }
    for c in 1..=max {
        let items = std::mem::take(&mut bucket[c]);
        for tt in items {
            if plain[tt] as usize <= c { continue; }
            plain[tt] = c as u8;
            list.push(tt);
            for k in 0..list.len() {
                let u = list[k];
                let cc = c + plain[u] as usize;
                if cc <= max && plain[join(tt, u)] as usize > cc { bucket[cc].push(join(tt, u)); }
            }
        }
    }
    let goal = tp as usize * ns + ts as usize;
    if plain[goal] == 255 { return Bound::Unreachable; }
    let mut away = vec![255u8; ps];
    away[goal] = 0;
    let mut sorted = list.clone();
    sorted.sort_by_key(|&x| plain[x]);
    let mut changed = true;
    while changed {
        changed = false;
        for &tt in &list {
            let mut value = away[tt] as usize;
            for &u in &sorted {
                if plain[u] as usize >= value { break; }
                let next = away[join(tt, u)];
                if next != 255 && next as usize + (plain[u] as usize) < value { value = next as usize + plain[u] as usize; }
            }
            if value < away[tt] as usize { away[tt] = value as u8; changed = true; }
        }
        if now() > deadline { return Bound::OutOfTime; }
    }
    let mut best = vec![255u8; ps * s_count];
    let mut done_t: Vec<Vec<usize>> = vec![Vec::new(); max + 1];
    let mut done_m: Vec<Vec<usize>> = vec![Vec::new(); max + 1];
    let mut wait_t: Vec<Vec<usize>> = vec![Vec::new(); max + 1];
    let mut wait_m: Vec<Vec<usize>> = vec![Vec::new(); max + 1];
    if max >= 1 {
        for &x in &common { wait_t[1].push(code(&stock[x])); wait_m[1].push(0); }
        for (k, &x) in scarce.iter().enumerate() { wait_t[1].push(code(&stock[x])); wait_m[1].push(1 << k); }
    }
    let mut ticks = 0u32;
    for c in 1..=max {
        let mut q = 0;
        while q < wait_t[c].len() {
            let (tt, m) = (wait_t[c][q], wait_m[c][q]);
            q += 1;
            if away[tt] == 255 || c + away[tt] as usize > max || best[tt * s_count + m] as usize <= c { continue; }
            let mut covered = false;
            let mut sub = m.wrapping_sub(1) & m;
            loop {
                if best[tt * s_count + sub] as usize <= c { covered = true; break; }
                if sub == 0 { break; }
                sub = (sub - 1) & m;
            }
            if covered { continue; }
            best[tt * s_count + m] = c as u8;
            done_t[c].push(tt);
            done_m[c].push(m);
            if tt == goal { return Bound::Least(c); }
            let mut c2 = 1;
            while c2 <= c && c + c2 <= max {
                for j in 0..done_t[c2].len() {
                    let (lt, lm) = (done_t[c2][j], done_m[c2][j]);
                    if m & lm != 0 { continue; }
                    let next = join(tt, lt);
                    let cc = c + c2;
                    if away[next] == 255 || cc + away[next] as usize > max || best[next * s_count + (m | lm)] as usize <= cc { continue; }
                    wait_t[cc].push(next);
                    wait_m[cc].push(m | lm);
                }
                c2 += 1;
            }
            ticks = ticks.wrapping_add(1);
            if (ticks & 1023) == 0 && now() > deadline { return Bound::OutOfTime; }
        }
        wait_t[c] = Vec::new();
        wait_m[c] = Vec::new();
    }
    Bound::Unreachable
}
