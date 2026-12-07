//! brain-wasm's engine in Zig (Nat 2026-12-08: "after rust then try to build from zig to wasm"). The same exports as
//! rust/src/lib.rs and the same bytes as brain-view's JavaScript: sums in f64, f32 stores, stable sorts for JS arrays,
//! total order for typed arrays, Math.hypot's Kahan algorithm, and the page's Math.cos / sin / log / log1p / cbrt as
//! imports. Concept and project ids arrive dense (0, 1, 2 ...), so most maps here are plain arrays.
//! Build: zig build-exe engine.zig -target wasm32-freestanding -fno-entry -rdynamic -O ReleaseFast
const std = @import("std");
const gpa = std.heap.wasm_allocator;

extern "env" fn cos(x: f64) f64;
extern "env" fn sin(x: f64) f64;
extern "env" fn log(x: f64) f64;
extern "env" fn log1p(x: f64) f64;
extern "env" fn cbrt(x: f64) f64;

const PI: f64 = std.math.pi;
const FRONT: f64 = 86400.0;
const FADE: f64 = 3.0 * 3600.0;
const FIVE: f64 = 5.0;

export fn alloc_bytes(n: usize) ?[*]u8 {
    return gpa.rawAlloc(@max(n, 8), .@"8", @returnAddress());
}
export fn free_bytes(p: [*]u8, n: usize) void {
    gpa.rawFree(p[0..@max(n, 8)], .@"8", @returnAddress());
}

fn hypot(v: []const f64) f64 {
    var max: f64 = 0;
    var nan = false;
    for (v) |x| {
        const a = @abs(x);
        if (std.math.isInf(a)) return std.math.inf(f64);
        if (std.math.isNan(a)) nan = true else if (a > max) max = a;
    }
    if (nan) return std.math.nan(f64);
    if (max == 0) return 0;
    var sum: f64 = 0;
    var comp: f64 = 0;
    for (v) |x| {
        const q = @abs(x) / max;
        const summand = q * q - comp;
        const next = sum + summand;
        comp = (next - sum) - summand;
        sum = next;
    }
    return @sqrt(sum) * max;
}

const Rng = struct {
    s: i32,
    fn next(self: *Rng) f64 {
        self.s = self.s +% 0x6d2b79f5;
        const s = self.s;
        var t: i32 = (s ^ @as(i32, @bitCast(@as(u32, @bitCast(s)) >> 15))) *% (1 | s);
        t = (t +% ((t ^ @as(i32, @bitCast(@as(u32, @bitCast(t)) >> 7))) *% (61 | t))) ^ t;
        const u: u32 = @bitCast(t ^ @as(i32, @bitCast(@as(u32, @bitCast(t)) >> 14)));
        return @as(f64, @floatFromInt(u)) / 4294967296.0;
    }
    fn gauss(self: *Rng) f64 {
        const a = self.next();
        const s = @sqrt(-2.0 * log(if (a != 0) a else 1e-9));
        return s * cos(2.0 * PI * self.next());
    }
};

fn fib(k: usize, n: usize) [3]f64 {
    const kf: f64 = @floatFromInt(k);
    const nf: f64 = @floatFromInt(n);
    const y = 1.0 - (2.0 * (kf + 0.5)) / nf;
    const q = 1.0 - y * y;
    const rad = @sqrt(if (q > 0) q else 0);
    const a = kf * PI * (3.0 - @sqrt(FIVE));
    return .{ rad * cos(a), y, rad * sin(a) };
}

/// Each file links to the newest earlier file sharing one of its first two concepts (ids, -1 = none). For one file
/// both concepts can point at the same earlier file: that link is written once, as JS's `seen` set does.
export fn links(n: usize, c0: [*]const i32, c1: [*]const i32, out: [*]u32) usize {
    var maxc: i32 = -1;
    for (0..n) |i| maxc = @max(maxc, @max(c0[i], c1[i]));
    const last = gpa.alloc(i64, @intCast(maxc + 1)) catch return 0;
    defer gpa.free(last);
    @memset(last, -1);
    var w: usize = 0;
    for (0..n) |i| {
        var first: i64 = -1;
        const cs = [2]i32{ c0[i], c1[i] };
        for (cs, 0..) |c, which| {
            if (c < 0) continue;
            const ci: usize = @intCast(c);
            const j = last[ci];
            if (j >= 0 and !(which == 1 and j == first)) {
                out[w] = @intCast(j);
                out[w + 1] = @intCast(i);
                w += 2;
                if (which == 0) first = j;
            }
            last[ci] = @intCast(i);
        }
    }
    return w;
}

fn key(x: f32) u32 {
    const b: u32 = @bitCast(x);
    return if (b & 0x80000000 != 0) ~b else b | 0x80000000;
}
fn lessF32(_: void, a: f32, b: f32) bool {
    return key(a) < key(b);
}
fn pct(v: []f32, q: f64) f64 {
    std.mem.sortUnstable(f32, v, {}, lessF32);   // values only: equal keys are equal bits, any order
    const at: usize = @intFromFloat(@floor(@as(f64, @floatFromInt(v.len)) * q));
    return v[@min(at, v.len - 1)];
}

fn robust(p: []f32, n: usize, centre: *[3]f64) f64 {
    if (n == 0) return 1.0;
    const axis = gpa.alloc(f32, n) catch return 1.0;
    defer gpa.free(axis);
    for (0..3) |x| {
        for (0..n) |i| axis[i] = p[i * 3 + x];
        centre[x] = (pct(axis, 0.02) + pct(axis, 0.98)) / 2.0;
    }
    for (0..n) |i| {
        for (0..3) |x| p[i * 3 + x] = @floatCast(@as(f64, p[i * 3 + x]) - centre[x]);
    }
    for (0..n) |i| axis[i] = @floatCast(hypot(&.{ p[i * 3], p[i * 3 + 1], p[i * 3 + 2] }));
    const p98 = pct(axis, 0.98);
    const f = 100.0 / (if (p98 == 0 or std.math.isNan(p98)) 100.0 else p98);
    for (p) |*v| v.* = @floatCast(@as(f64, v.*) * f);
    return f;
}

fn relax(p: []f32, pairs: []const u32, iters: u32, rest: f64, k: f64) void {
    for (0..iters) |_| {
        var e: usize = 0;
        while (e + 1 < pairs.len) : (e += 2) {
            const a = pairs[e] * 3;
            const b = pairs[e + 1] * 3;
            const dx = @as(f64, p[b]) - p[a];
            const dy = @as(f64, p[b + 1]) - p[a + 1];
            const dz = @as(f64, p[b + 2]) - p[a + 2];
            const len = hypot(&.{ dx, dy, dz });
            if (len < rest) continue;
            const s = (k * (len - rest)) / len;
            p[a] = @floatCast(p[a] + dx * s);
            p[a + 1] = @floatCast(p[a + 1] + dy * s);
            p[a + 2] = @floatCast(p[a + 2] + dz * s);
            p[b] = @floatCast(p[b] - dx * s);
            p[b + 1] = @floatCast(p[b + 1] - dy * s);
            p[b + 2] = @floatCast(p[b + 2] - dz * s);
        }
    }
}

const BySize = struct {
    size: []const usize,
    fn bigger(self: BySize, a: usize, b: usize) bool {
        return self.size[a] > self.size[b];
    }
};

/// The whole of layouts(), as rust/src/lib.rs `layout`: same arguments, same outputs, same bytes.
export fn layout(n: usize, proj: [*]const u32, cfirst: [*]const i32, pairs_p: [*]const u32, m: usize,
    all_p: [*]f32, rooms_p: [*]f32, centre: *[3]f64, islands: [*]f64) usize {
    const pairs = pairs_p[0 .. m * 2];
    const all = all_p[0 .. n * 3];
    const rooms = rooms_p[0 .. n * 3];
    var rand = Rng{ .s = 7 };
    // projects, in order of first appearance, each file's index in order; then largest first (stable)
    var count: usize = 0;
    for (0..n) |i| count = @max(count, proj[i] + 1);
    const size = gpa.alloc(usize, count) catch return 0;
    defer gpa.free(size);
    @memset(size, 0);
    for (0..n) |i| size[proj[i]] += 1;
    const start = gpa.alloc(usize, count + 1) catch return 0;
    defer gpa.free(start);
    start[0] = 0;
    for (0..count) |p| start[p + 1] = start[p] + size[p];
    const fill = gpa.alloc(usize, count) catch return 0;
    defer gpa.free(fill);
    @memcpy(fill, start[0..count]);
    const members = gpa.alloc(usize, @max(n, 1)) catch return 0;
    defer gpa.free(members);
    for (0..n) |i| {
        members[fill[proj[i]]] = i;
        fill[proj[i]] += 1;
    }
    var order_list = std.ArrayList(usize).initCapacity(gpa, count) catch return 0;
    defer order_list.deinit(gpa);
    for (0..count) |p| if (size[p] > 0) order_list.appendAssumeCapacity(p);
    const order = order_list.items;
    std.mem.sort(usize, order, BySize{ .size = size }, BySize.bigger);
    const np = order.len;
    const r = gpa.alloc(f64, @max(np, 1)) catch return 0;
    defer gpa.free(r);
    const p_of = gpa.alloc(usize, @max(count, 1)) catch return 0;
    defer gpa.free(p_of);
    for (order, 0..) |p, k| {
        r[k] = 5.0 + 3.2 * cbrt(@floatFromInt(size[p]));
        p_of[p] = k;
    }
    // project centres: links between projects pull them to touching distance, overlaps push apart
    const c = gpa.alloc([3]f64, @max(np, 1)) catch return 0;
    defer gpa.free(c);
    for (0..np) |k| {
        const f = fib(k, @max(np, 2));
        c[k] = .{ f[0] * 60.0, f[1] * 60.0, f[2] * 60.0 };
    }
    var w = std.AutoHashMap(u64, u32).init(gpa);
    defer w.deinit();
    var e: usize = 0;
    while (e + 1 < pairs.len) : (e += 2) {
        const a = p_of[proj[pairs[e]]];
        const b = p_of[proj[pairs[e + 1]]];
        if (a != b) {
            const g = w.getOrPutValue(@as(u64, @min(a, b)) * np + @max(a, b), 0) catch return 0;
            g.value_ptr.* += 1;
        }
    }
    const force = gpa.alloc([3]f64, @max(np, 1)) catch return 0;
    defer gpa.free(force);
    for (0..260) |_| {
        for (force[0..np]) |*f| f.* = .{ 0, 0, 0 };
        for (0..np) |a| {
            for (a + 1..np) |b| {
                const d = [3]f64{ c[b][0] - c[a][0], c[b][1] - c[a][1], c[b][2] - c[a][2] };
                const h = hypot(&d);
                const l = if (h == 0 or std.math.isNan(h)) 0.01 else h;
                const min = (r[a] + r[b]) * 0.8;
                const lk = w.get(@as(u64, a) * np + b) orelse 0;
                const pull = if (lk != 0) log1p(@floatFromInt(lk)) * 0.03 * (l - min) else 0.0;
                const push = if (l < min) (min - l) * 0.4 else 0.0;
                const s = pull - push;
                for (0..3) |x| {
                    force[a][x] += (d[x] / l) * s;
                    force[b][x] -= (d[x] / l) * s;
                }
            }
        }
        for (0..np) |a| {
            for (0..3) |x| c[a][x] += force[a][x] * 0.5 - c[a][x] * 0.006;
        }
    }
    // inside a project: one cluster per first concept, the largest in the middle
    var maxc: i32 = 0;
    for (0..n) |i| maxc = @max(maxc, cfirst[i]);
    const stamp = gpa.alloc(usize, @intCast(maxc + 1)) catch return 0;
    defer gpa.free(stamp);
    @memset(stamp, 0);
    const sub_of = gpa.alloc(usize, @intCast(maxc + 1)) catch return 0;
    defer gpa.free(sub_of);
    const local = gpa.alloc(f32, @max(n * 3, 1)) catch return 0;
    defer gpa.free(local);
    @memset(local, 0);
    const sub_n = gpa.alloc(usize, @max(n, 1)) catch return 0;
    defer gpa.free(sub_n);
    const sub_start = gpa.alloc(usize, n + 1) catch return 0;
    defer gpa.free(sub_start);
    const sub_fill = gpa.alloc(usize, @max(n, 1)) catch return 0;
    defer gpa.free(sub_fill);
    const sub_members = gpa.alloc(usize, @max(n, 1)) catch return 0;
    defer gpa.free(sub_members);
    const sub_order = gpa.alloc(usize, @max(n, 1)) catch return 0;
    defer gpa.free(sub_order);
    for (order, 0..) |p, k| {
        const mine = members[start[p] .. start[p] + size[p]];
        var ns: usize = 0;
        for (mine) |i| {
            const ci: usize = @intCast(cfirst[i]);
            if (stamp[ci] != k + 1) {
                stamp[ci] = k + 1;
                sub_of[ci] = ns;
                sub_n[ns] = 0;
                ns += 1;
            }
            sub_n[sub_of[ci]] += 1;
        }
        sub_start[0] = 0;
        for (0..ns) |s| sub_start[s + 1] = sub_start[s] + sub_n[s];
        @memcpy(sub_fill[0..ns], sub_start[0..ns]);
        for (mine) |i| {
            const s = sub_of[@intCast(cfirst[i])];
            sub_members[sub_fill[s]] = i;
            sub_fill[s] += 1;
        }
        for (0..ns) |s| sub_order[s] = s;
        std.mem.sort(usize, sub_order[0..ns], BySize{ .size = sub_n[0..ns] }, BySize.bigger);
        for (sub_order[0..ns], 0..) |s, rank| {
            const dir = fib(rank, @max(ns, 2));
            const off = if (rank == 0) 0.0 else r[k] * (0.3 + 0.5 * rand.next());
            const sig = 0.9 + 0.9 * cbrt(@floatFromInt(sub_n[s]));
            for (sub_members[sub_start[s] .. sub_start[s] + sub_n[s]]) |i| {
                for (0..3) |x| local[i * 3 + x] = @floatCast(dir[x] * off + rand.gauss() * sig);
            }
        }
    }
    for (order, 0..) |p, k| {
        for (members[start[p] .. start[p] + size[p]]) |i| {
            for (0..3) |x| all[i * 3 + x] = @floatCast(c[k][x] + @as(f64, local[i * 3 + x]));
        }
    }
    relax(all, pairs, 18, 2.5, 0.05);
    _ = robust(all, n, centre);
    // Separate: islands on a sunflower spiral, largest first, none overlapping
    const isl = gpa.alloc([5]f64, @max(np, 1)) catch return 0; // cx, cy, cz, r, files
    defer gpa.free(isl);
    for (order, 0..) |p, k| {
        const rr = 3.0 + 1.7 * cbrt(@floatFromInt(size[p]));
        var at = [3]f64{ 0, 0, 0 };
        if (k != 0) {
            var t: usize = k;
            while (true) : (t += 1) {
                const tf: f64 = @floatFromInt(t);
                const a = tf * 2.39996;
                const big = 6.0 * @sqrt(tf);
                at = .{ big * cos(a), big * sin(a), 0 };
                var clear = true;
                for (isl[0..k]) |q| {
                    if (!(hypot(&.{ q[0] - at[0], q[1] - at[1] }) > q[3] + rr + 2.5)) {
                        clear = false;
                        break;
                    }
                }
                if (clear) break;
            }
        }
        const scale = rr / r[k];
        for (members[start[p] .. start[p] + size[p]]) |i| {
            for (0..3) |x| rooms[i * 3 + x] = @floatCast(at[x] + @as(f64, local[i * 3 + x]) * scale);
        }
        isl[k] = .{ at[0], at[1], at[2], rr, @floatFromInt(size[p]) };
    }
    var rm: [3]f64 = undefined;
    const f = robust(rooms, n, &rm);
    for (order, 0..) |p, k| {
        islands[k * 6] = @floatFromInt(p);
        islands[k * 6 + 1] = isl[k][4];
        for (0..3) |x| islands[k * 6 + 2 + x] = (isl[k][x] - rm[x]) * f;
        islands[k * 6 + 5] = isl[k][3] * f;
    }
    return np;
}

export fn paint(n: usize, k_now: [*]const f32, base: [*]const f32, t0: [*]const f64, col: [*]f32,
    t_cut: f64, tw: f64, focus: u32, rest: f64) void {
    for (0..n) |i| {
        const age = t_cut - t0[i];
        const vis: f64 = if (age >= 0) 1.0 else if (age > -FADE) 1.0 + age / FADE else 0.0;
        const style: f64 = if (focus != 0) 1.0 else 1.0 + tw * ((if (age >= 0 and age < FRONT) 2.6 / rest else 0.55) - 1.0);
        const k = @as(f64, k_now[i]) * vis * style;
        for (0..3) |j| col[i * 3 + j] = @floatCast(@as(f64, base[i * 3 + j]) * k);
    }
}

export fn ease(n: usize, k_from: [*]const f32, k_to: [*]const f32, k_now: [*]f32, e: f64) void {
    for (0..n) |i| {
        const a: f64 = k_from[i];
        k_now[i] = @floatCast(a + (@as(f64, k_to[i]) - a) * e);
    }
}

export fn pick(n: usize, pos: [*]const f32, on: [*]const u8, t0: [*]const f64, t_cut: f64,
    ox: f64, oy: f64, oz: f64, dx: f64, dy: f64, dz: f64, wx: f64, wy: f64, wz: f64, threshold: f64) i32 {
    const lim = threshold * threshold;
    var best: i32 = -1;
    var best_d = std.math.inf(f64);
    for (0..n) |i| {
        const px: f64 = pos[i * 3];
        const py: f64 = pos[i * 3 + 1];
        const pz: f64 = pos[i * 3 + 2];
        const dd = (px - ox) * dx + (py - oy) * dy + (pz - oz) * dz;
        const qx = if (dd < 0) ox else ox + dx * dd;
        const qy = if (dd < 0) oy else oy + dy * dd;
        const qz = if (dd < 0) oz else oz + dz * dd;
        const ex = qx - px;
        const ey = qy - py;
        const ez = qz - pz;
        if (ex * ex + ey * ey + ez * ez >= lim) continue;
        if (on[i] == 0 or !(t0[i] < t_cut)) continue;
        const fx = wx - qx;
        const fy = wy - qy;
        const fz = wz - qz;
        const dist = @sqrt(fx * fx + fy * fy + fz * fz);
        if (dist < best_d) {
            best_d = dist;
            best = @intCast(i);
        }
    }
    return best;
}
