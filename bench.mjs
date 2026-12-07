// bench.mjs: JavaScript against the Rust and Zig engines, in the browser the page runs in (Nat 2026-12-08: "can we
// compare performance? or put something that need wasm or wasm win?"). Same input for all three, median of several
// runs, each step brain-wasm moves: concept links, the whole layout, one frame of colours (paint), one pointer pick.
// On the real brain and on synthetic brains about 5x and 10x its size (the map3d API stops at 50,000 chunks).
// Run on the Brain WASM page (the hook exists while it is open): await brainBench()   or   brainBench({ sizes: [] })
import { conceptLinks, loadBrain, timeline } from '../../brain-view/ui/brain-data.mjs';
import { layouts } from '../../brain-view/ui/brain-layout.mjs';
import { loadEngine } from './engine.mjs';

const FRONT = 86400, FADE = 3 * 3600;
const median = (xs) => xs.slice().sort((a, b) => a - b)[xs.length >> 1];
/** ms per call: `samples` timings of `batch` calls each, the median. */
function time(fn, samples, batch = 1) {
  const xs = [];
  for (let s = 0; s < samples; s++) { const t = performance.now(); for (let b = 0; b < batch; b++) fn(b); xs.push((performance.now() - t) / batch); }
  return median(xs);
}
function seeded(seed) { return () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648); }

/** A brain like the real one: one big project, a long tail of concepts, dated files, n of them. */
export function syntheticBrain(n) {
  const r = seeded(11), sizes = [0.45, 0.12, 0.09, 0.07, 0.06, 0.05, 0.05, 0.04, 0.03, 0.02, 0.01, 0.01];
  const files = Array.from({ length: n }, (_, i) => {
    let u = r(), k = 0;
    while (k < sizes.length - 1 && u > sizes[k]) u -= sizes[k++];
    const concepts = Array.from({ length: Math.floor(r() * 4) }, () => `c${Math.floor(Math.max(200, n / 50) * r() ** 3)}`);
    return { project: `org/project-${k}`, concepts, day: 20400 + Math.floor((i / n) * 300) };
  });
  files.forEach((f, i) => { f.t0 = f.day * 86400 - 7 * 3600 + (i % 97) * 600; });
  return files;
}

// brain-motion.mjs applyK, the JavaScript the engine's paint replaces (focus off, the tween at its middle)
function jsPaint(N, kNow, base, t0, col, tCut, tw, REST) {
  for (let i = 0; i < N; i++) {
    const age = tCut - t0[i], vis = age >= 0 ? 1 : age > -FADE ? 1 + age / FADE : 0;
    const style = 1 + tw * ((age >= 0 && age < FRONT ? 2.6 / REST : 0.55) - 1);
    const k = kNow[i] * vis * style;
    col[i * 3] = base[i * 3] * k; col[i * 3 + 1] = base[i * 3 + 1] * k; col[i * 3 + 2] = base[i * 3 + 2] * k;
  }
}

async function benchOne(label, files, engines, THREE, big) {
  const N = files.length, tl = timeline(files), r = seeded(3), row = { brain: label, files: N };
  const pairs = conceptLinks(files), L = layouts(files, pairs, null);
  row.links = pairs.length / 2;
  const reps = big ? 3 : 7;
  // the scene brain-view draws: positions, a raycaster at brain-view's threshold, rays aimed at random files
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(L.all), 3));
  const pts = new THREE.Points(geo, new THREE.PointsMaterial()), ray = new THREE.Raycaster();
  ray.params.Points.threshold = N > 20000 ? 0.7 : 1.2;
  const rays = Array.from({ length: 32 }, () => {
    const at = Math.floor(r() * N), from = new THREE.Vector3(r() - 0.5, r() - 0.5, r() - 0.5).normalize().multiplyScalar(300);
    return [from, new THREE.Vector3(L.all[at * 3], L.all[at * 3 + 1], L.all[at * 3 + 2]).sub(from).normalize()];
  });
  const tCut = tl.sortedT0[Math.floor(N * 0.7)], kNow = Float32Array.from({ length: N }, () => r() * 2), base = Float32Array.from({ length: N * 3 }, () => r());
  const col = new Float32Array(N * 3);
  row.js = {
    links: time(() => conceptLinks(files), reps),
    layout: time(() => layouts(files, pairs, null), big ? 2 : 5),
    paint: time(() => jsPaint(N, kNow, base, tl.t0, col, tCut, 0.5, 1.25), 9, 20),
    pick: time((b) => { ray.set(...rays[b % rays.length]); ray.intersectObject(pts).find((h) => tl.t0[h.index] < tCut); }, 9, 16),
  };
  for (const E of engines) {
    // links and layout allocate (temporaries); the frame buffers come after them, as in the page, and nothing
    // allocates once they exist (a grown memory would detach the views): a fresh engine per brain
    const t = { links: time(() => E.links(files), reps), layout: time(() => E.layouts(files, pairs), big ? 2 : 5) };
    const B = E.buffers(N, tl.t0);
    B.xyz.set(L.all); B.kNow.set(kNow); B.base.set(base);
    t.paint = time(() => E.paint(tCut, 0.5, false, 1.25), 9, 20);
    t.pick = time((b) => { ray.set(...rays[b % rays.length]); E.pick(ray, pts, tCut); }, 9, 16);
    row[E.name] = t;
  }
  return row;
}

/** { THREE, host } from the page; sizes: synthetic brains to add after the real one. Returns rows and a text table. */
export async function run({ THREE, host, sizes = [50000, 100000] }) {
  const { files } = await loadBrain(null, null, host);
  const load = (name) => loadEngine(host.ui(`brain_engine_${name}.wasm`), name);
  const rows = [];
  rows.push(await benchOne('real brain', files, [await load('rust'), await load('zig')], THREE, false));
  for (const n of sizes) rows.push(await benchOne(`synthetic ${n.toLocaleString()}`, syntheticBrain(n), [await load('rust'), await load('zig')], THREE, true));
  const ms = (v) => (v >= 10 ? v.toFixed(0) : v >= 1 ? v.toFixed(1) : v.toFixed(3));
  const lines = [];
  for (const r of rows) {
    lines.push(`${r.brain} · ${r.files.toLocaleString()} files · ${r.links.toLocaleString()} links`);
    for (const step of ['links', 'layout', 'paint', 'pick']) {
      const js = r.js[step], ru = r.rust[step], zi = r.zig[step];
      lines.push(`  ${step.padEnd(7)} js ${ms(js).padStart(8)} ms   rust ${ms(ru).padStart(8)} ms (${(js / ru).toFixed(1)}x)   zig ${ms(zi).padStart(8)} ms (${(js / zi).toFixed(1)}x)`);
    }
  }
  return { rows, table: lines.join('\n'), agent: navigator.userAgent };
}
