//! brain-wasm's engine in Rust (Nat 2026-12-08: "we just build brain.mjs so need more version to brain-wasm").
//! The numbers of brain-view moved into WebAssembly; the shell (UI, three.js, strings) stays JavaScript:
//!
//! - `links`:  each file to the newest earlier file sharing one of its first two concepts (brain-data conceptLinks)
//! - `layout`: Combined and Separate, the whole of brain-layout.mjs layouts(): project centres, concept clusters,
//!             the link pull, robust centring, the sunflower islands
//! - `paint`, `ease`: the per-frame colour of every point (brain-motion applyK and its brightness tween)
//! - `pick`:   the point under the mouse, as three.js Points.raycast + sort + find(visible)
//!
//! Same bytes as the JavaScript brain, on purpose: every sum in f64, every store rounded to f32 as a Float32Array
//! does, stable sorts where JS sorts arrays, total order where JS sorts typed arrays, Math.hypot's Kahan algorithm,
//! and the page's own Math.cos / sin / log / log1p / cbrt imported (each engine's libm differs in the last bit).
//! No dependencies, no wasm-bindgen: JS allocates in this memory, passes pointers, reads the results in place.
//! zig/engine.zig exports the same functions; tests/equiv.test.mjs checks Rust = Zig = brain-view's JS.

use std::alloc::{alloc, dealloc, Layout};
use std::collections::BTreeMap;
use std::f64::consts::PI;

#[link(wasm_import_module = "env")]
extern "C" {
    #[link_name = "cos"] fn js_cos(x: f64) -> f64;
    #[link_name = "sin"] fn js_sin(x: f64) -> f64;
    #[link_name = "log"] fn js_log(x: f64) -> f64;
    #[link_name = "log1p"] fn js_log1p(x: f64) -> f64;
    #[link_name = "cbrt"] fn js_cbrt(x: f64) -> f64;
}
fn cos(x: f64) -> f64 { unsafe { js_cos(x) } }
fn sin(x: f64) -> f64 { unsafe { js_sin(x) } }
fn log(x: f64) -> f64 { unsafe { js_log(x) } }
fn log1p(x: f64) -> f64 { unsafe { js_log1p(x) } }
fn cbrt(x: f64) -> f64 { unsafe { js_cbrt(x) } }

const FRONT: f64 = 86400.0;
const FADE: f64 = 3.0 * 3600.0;

// ---- memory: bytes, 8-aligned, so any of f64 / f32 / u32 / i32 / u8 fits
#[no_mangle]
pub extern "C" fn alloc_bytes(n: usize) -> *mut u8 { unsafe { alloc(Layout::from_size_align(n.max(8), 8).unwrap()) } }
#[no_mangle]
pub extern "C" fn free_bytes(p: *mut u8, n: usize) { unsafe { dealloc(p, Layout::from_size_align(n.max(8), 8).unwrap()) } }

/// Math.hypot as V8 and JavaScriptCore compute it: scale by the largest magnitude, Kahan-sum the squares.
fn hypot(v: &[f64]) -> f64 {
    let mut max = 0.0f64;
    let mut nan = false;
    for x in v {
        let a = x.abs();
        if a.is_infinite() { return f64::INFINITY; }
        if a.is_nan() { nan = true; } else if a > max { max = a; }
    }
    if nan { return f64::NAN; }
    if max == 0.0 { return 0.0; }
    let (mut sum, mut comp) = (0.0f64, 0.0f64);
    for x in v {
        let n = x.abs() / max;
        let summand = n * n - comp;
        let next = sum + summand;
        comp = (next - sum) - summand;
        sum = next;
    }
    sum.sqrt() * max
}

/// brain-layout.mjs rng(): mulberry32 on int32 arithmetic (| 0, Math.imul, >>>).
struct Rng(i32);
impl Rng {
    fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x6d2b79f5);
        let s = self.0;
        let mut t = (s ^ ((s as u32 >> 15) as i32)).wrapping_mul(1 | s);
        t = t.wrapping_add((t ^ ((t as u32 >> 7) as i32)).wrapping_mul(61 | t)) ^ t;
        ((t ^ ((t as u32 >> 14) as i32)) as u32) as f64 / 4294967296.0
    }
    /// gauss(r): Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(2 * Math.PI * r())
    fn gauss(&mut self) -> f64 {
        let a = self.next();
        let s = (-2.0 * log(if a != 0.0 { a } else { 1e-9 })).sqrt();
        s * cos(2.0 * PI * self.next())
    }
}

fn fib(k: usize, n: usize) -> [f64; 3] {
    let (k, n) = (k as f64, n as f64);
    let y = 1.0 - (2.0 * (k + 0.5)) / n;
    let q = 1.0 - y * y;
    let rad = (if q > 0.0 { q } else { 0.0 }).sqrt();
    let a = k * PI * (3.0 - 5f64.sqrt());
    [rad * cos(a), y, rad * sin(a)]
}

/// Each file links to the newest earlier file that shares one of its first two concepts (ids, -1 = none).
/// Writes index pairs to `out` (room for 4 * n) and returns how many u32 it wrote. Concept ids arrive dense, so the
/// "last file with this concept" map is an array; for one file both concepts can name the same earlier file, and
/// that link is written once, as JS's `seen` set does.
#[no_mangle]
pub extern "C" fn links(n: usize, c0: *const i32, c1: *const i32, out: *mut u32) -> usize {
    let (c0, c1) = unsafe { (std::slice::from_raw_parts(c0, n), std::slice::from_raw_parts(c1, n)) };
    let out = unsafe { std::slice::from_raw_parts_mut(out, n * 4) };
    let maxc = c0.iter().chain(c1.iter()).copied().max().unwrap_or(-1);
    let mut last = vec![-1i64; (maxc + 1).max(0) as usize];
    let mut w = 0usize;
    for i in 0..n {
        let mut first = -1i64;
        for (which, c) in [c0[i], c1[i]].into_iter().enumerate() {
            if c < 0 { continue; }
            let j = last[c as usize];
            if j >= 0 && !(which == 1 && j == first) {
                out[w] = j as u32; out[w + 1] = i as u32; w += 2;
                if which == 0 { first = j; }
            }
            last[c as usize] = i as i64;
        }
    }
    w
}

fn pct(v: &mut [f32], q: f64) -> f64 {
    v.sort_unstable_by(|a, b| a.total_cmp(b));
    v[((v.len() as f64 * q).floor() as usize).min(v.len() - 1)] as f64
}

/// brain-layout.mjs robust(): centre on the 2%..98% box middle, scale so 98% sit inside radius 100.
fn robust(p: &mut [f32], n: usize, centre: &mut [f64; 3]) -> f64 {
    if n == 0 { return 1.0; }
    let mut axis = vec![0f32; n];
    for x in 0..3 {
        for i in 0..n { axis[i] = p[i * 3 + x]; }
        centre[x] = (pct(&mut axis, 0.02) + pct(&mut axis, 0.98)) / 2.0;
    }
    for i in 0..n { for x in 0..3 { p[i * 3 + x] = (p[i * 3 + x] as f64 - centre[x]) as f32; } }
    for i in 0..n { axis[i] = hypot(&[p[i * 3] as f64, p[i * 3 + 1] as f64, p[i * 3 + 2] as f64]) as f32; }
    let p98 = pct(&mut axis, 0.98);
    let f = 100.0 / if p98 == 0.0 || p98.is_nan() { 100.0 } else { p98 };
    for v in p.iter_mut() { *v = (*v as f64 * f) as f32; }
    f
}

fn relax(p: &mut [f32], pairs: &[u32], iters: u32, rest: f64, k: f64) {
    for _ in 0..iters {
        for e in pairs.chunks_exact(2) {
            let (a, b) = (e[0] as usize * 3, e[1] as usize * 3);
            let dx = p[b] as f64 - p[a] as f64;
            let dy = p[b + 1] as f64 - p[a + 1] as f64;
            let dz = p[b + 2] as f64 - p[a + 2] as f64;
            let len = hypot(&[dx, dy, dz]);
            if len < rest { continue; }
            let s = (k * (len - rest)) / len;
            p[a] = (p[a] as f64 + dx * s) as f32; p[a + 1] = (p[a + 1] as f64 + dy * s) as f32; p[a + 2] = (p[a + 2] as f64 + dz * s) as f32;
            p[b] = (p[b] as f64 - dx * s) as f32; p[b + 1] = (p[b + 1] as f64 - dy * s) as f32; p[b + 2] = (p[b + 2] as f64 - dz * s) as f32;
        }
    }
}

/// The whole of layouts(): `proj` (project id per file, numbered in order of first appearance), `cfirst` (id of the
/// first concept, '' included), `pairs` (m links). Writes `all` and `rooms` (n * 3), `centre` (all's box middle, 3)
/// and per island, largest project first, [project id, files, cx, cy, cz, r] into `islands` (6 per project).
#[no_mangle]
pub extern "C" fn layout(n: usize, proj: *const u32, cfirst: *const i32, pairs: *const u32, m: usize,
                         all: *mut f32, rooms: *mut f32, centre: *mut f64, islands: *mut f64) -> usize {
    let proj = unsafe { std::slice::from_raw_parts(proj, n) };
    let cfirst = unsafe { std::slice::from_raw_parts(cfirst, n) };
    let pairs = unsafe { std::slice::from_raw_parts(pairs, m * 2) };
    let all = unsafe { std::slice::from_raw_parts_mut(all, n * 3) };
    let rooms = unsafe { std::slice::from_raw_parts_mut(rooms, n * 3) };
    let mut rand = Rng(7);
    // projects in first-appearance order, then largest first (a stable sort, as Array.prototype.sort)
    let count = proj.iter().map(|&p| p as usize + 1).max().unwrap_or(0);
    let mut idx: Vec<Vec<usize>> = vec![Vec::new(); count];
    for (i, &p) in proj.iter().enumerate() { idx[p as usize].push(i); }
    let mut order: Vec<usize> = (0..count).filter(|&p| !idx[p].is_empty()).collect();
    order.sort_by(|&a, &b| idx[b].len().cmp(&idx[a].len()));
    let np = order.len();
    let r: Vec<f64> = order.iter().map(|&p| 5.0 + 3.2 * cbrt(idx[p].len() as f64)).collect();
    let mut p_of = vec![0usize; count];
    for (k, &p) in order.iter().enumerate() { p_of[p] = k; }
    // project centres: links between projects pull them to touching distance, overlaps push apart
    let mut c: Vec<[f64; 3]> = (0..np).map(|k| { let f = fib(k, np.max(2)); [f[0] * 60.0, f[1] * 60.0, f[2] * 60.0] }).collect();
    let mut w = BTreeMap::<usize, u32>::new();
    for e in pairs.chunks_exact(2) {
        let (a, b) = (p_of[proj[e[0] as usize] as usize], p_of[proj[e[1] as usize] as usize]);
        if a != b { *w.entry(a.min(b) * np + a.max(b)).or_insert(0) += 1; }
    }
    for _ in 0..260 {
        let mut f = vec![[0f64; 3]; np];
        for a in 0..np {
            for b in a + 1..np {
                let d = [c[b][0] - c[a][0], c[b][1] - c[a][1], c[b][2] - c[a][2]];
                let h = hypot(&d);
                let l = if h == 0.0 || h.is_nan() { 0.01 } else { h };
                let min = (r[a] + r[b]) * 0.8;
                let links = *w.get(&(a * np + b)).unwrap_or(&0);
                let pull = if links != 0 { log1p(links as f64) * 0.03 * (l - min) } else { 0.0 };
                let push = if l < min { (min - l) * 0.4 } else { 0.0 };
                let s = pull - push;
                for x in 0..3 { f[a][x] += (d[x] / l) * s; f[b][x] -= (d[x] / l) * s; }
            }
        }
        for a in 0..np { for x in 0..3 { c[a][x] += f[a][x] * 0.5 - c[a][x] * 0.006; } }
    }
    // inside a project: one cluster per first concept, the largest in the middle
    let mut local = vec![0f32; n * 3];
    for (k, &p) in order.iter().enumerate() {
        let mut at = BTreeMap::<i32, usize>::new();
        let mut subs: Vec<Vec<usize>> = Vec::new();
        for &i in &idx[p] {
            let s = *at.entry(cfirst[i]).or_insert_with(|| { subs.push(Vec::new()); subs.len() - 1 });
            subs[s].push(i);
        }
        subs.sort_by(|a, b| b.len().cmp(&a.len()));
        let ns = subs.len();
        for (s, members) in subs.iter().enumerate() {
            let dir = fib(s, ns.max(2));
            let off = if s == 0 { 0.0 } else { r[k] * (0.3 + 0.5 * rand.next()) };
            let sig = 0.9 + 0.9 * cbrt(members.len() as f64);
            for &i in members { for x in 0..3 { local[i * 3 + x] = (dir[x] * off + rand.gauss() * sig) as f32; } }
        }
    }
    for (k, &p) in order.iter().enumerate() {
        for &i in &idx[p] { for x in 0..3 { all[i * 3 + x] = (c[k][x] + local[i * 3 + x] as f64) as f32; } }
    }
    relax(all, pairs, 18, 2.5, 0.05);
    let mut mid = [0f64; 3];
    robust(all, n, &mut mid);
    unsafe { std::slice::from_raw_parts_mut(centre, 3).copy_from_slice(&mid); }
    // Separate: islands on a sunflower spiral, largest first, none overlapping
    let mut isl: Vec<([f64; 3], f64, usize, usize)> = Vec::new();
    for (k, &p) in order.iter().enumerate() {
        let rr = 3.0 + 1.7 * cbrt(idx[p].len() as f64);
        let mut at = [0f64; 3];
        if k != 0 {
            let mut t = k;
            loop {
                let (a, big) = (t as f64 * 2.39996, 6.0 * (t as f64).sqrt());
                at = [big * cos(a), big * sin(a), 0.0];
                if isl.iter().all(|q| hypot(&[q.0[0] - at[0], q.0[1] - at[1]]) > q.1 + rr + 2.5) { break; }
                t += 1;
            }
        }
        let scale = rr / r[k];
        for &i in &idx[p] { for x in 0..3 { rooms[i * 3 + x] = (at[x] + local[i * 3 + x] as f64 * scale) as f32; } }
        isl.push((at, rr, idx[p].len(), p));
    }
    let mut rm = [0f64; 3];
    let f = robust(rooms, n, &mut rm);
    let out = unsafe { std::slice::from_raw_parts_mut(islands, np * 6) };
    for (k, q) in isl.iter().enumerate() {
        out[k * 6] = q.3 as f64; out[k * 6 + 1] = q.2 as f64;
        for x in 0..3 { out[k * 6 + 2 + x] = (q.0[x] - rm[x]) * f; }
        out[k * 6 + 5] = q.1 * f;
    }
    np
}

/// brain-motion applyK: the colour of every point from its brightness, the time cutoff and the tween.
#[no_mangle]
pub extern "C" fn paint(n: usize, k_now: *const f32, base: *const f32, t0: *const f64, col: *mut f32,
                        t_cut: f64, tw: f64, focus: u32, rest: f64) {
    let (k_now, base, t0) = unsafe { (std::slice::from_raw_parts(k_now, n), std::slice::from_raw_parts(base, n * 3), std::slice::from_raw_parts(t0, n)) };
    let col = unsafe { std::slice::from_raw_parts_mut(col, n * 3) };
    for i in 0..n {
        let age = t_cut - t0[i];
        let vis = if age >= 0.0 { 1.0 } else if age > -FADE { 1.0 + age / FADE } else { 0.0 };
        let style = if focus != 0 { 1.0 } else { 1.0 + tw * ((if age >= 0.0 && age < FRONT { 2.6 / rest } else { 0.55 }) - 1.0) };
        let k = k_now[i] as f64 * vis * style;
        for j in 0..3 { col[i * 3 + j] = (base[i * 3 + j] as f64 * k) as f32; }
    }
}

/// The brightness tween: kNow = kFrom + (kTo - kFrom) * e.
#[no_mangle]
pub extern "C" fn ease(n: usize, k_from: *const f32, k_to: *const f32, k_now: *mut f32, e: f64) {
    let (a, b) = unsafe { (std::slice::from_raw_parts(k_from, n), std::slice::from_raw_parts(k_to, n)) };
    let now = unsafe { std::slice::from_raw_parts_mut(k_now, n) };
    for i in 0..n { let f = a[i] as f64; now[i] = (f + (b[i] as f64 - f) * e) as f32; }
}

/// three.js Points.raycast, sorted by distance, then the first visible: the point under the mouse, or -1.
/// o / d: the ray in the points' local space (as three.js makes it), w: the ray's world origin.
#[no_mangle]
pub extern "C" fn pick(n: usize, pos: *const f32, on: *const u8, t0: *const f64, t_cut: f64,
                       ox: f64, oy: f64, oz: f64, dx: f64, dy: f64, dz: f64, wx: f64, wy: f64, wz: f64, threshold: f64) -> i32 {
    let (p, on, t0) = unsafe { (std::slice::from_raw_parts(pos, n * 3), std::slice::from_raw_parts(on, n), std::slice::from_raw_parts(t0, n)) };
    let lim = threshold * threshold;
    let (mut best, mut best_d) = (-1i32, f64::INFINITY);
    for i in 0..n {
        let (px, py, pz) = (p[i * 3] as f64, p[i * 3 + 1] as f64, p[i * 3 + 2] as f64);
        let dd = (px - ox) * dx + (py - oy) * dy + (pz - oz) * dz;
        let (qx, qy, qz) = if dd < 0.0 { (ox, oy, oz) } else { (ox + dx * dd, oy + dy * dd, oz + dz * dd) };
        let (ex, ey, ez) = (qx - px, qy - py, qz - pz);
        if ex * ex + ey * ey + ez * ez >= lim { continue; }
        if on[i] == 0 || !(t0[i] < t_cut) { continue; }
        let (fx, fy, fz) = (wx - qx, wy - qy, wz - qz);
        let dist = (fx * fx + fy * fy + fz * fz).sqrt();
        if dist < best_d { best_d = dist; best = i as i32; }
    }
    best
}
