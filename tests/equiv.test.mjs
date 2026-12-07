// brain-wasm's engines must give the bytes brain-view's JavaScript gives (Nat 2026-12-08: "brain-wasm", "then try to
// build from zig"; and from 2026-12-07: "make it exactly the same as the past"). For each engine built (Rust, Zig):
// links = conceptLinks, layout = layouts() with no WASM, colours = brain-motion's own loops (paint, travel, tween),
// pick = three.js Points.raycast + find(visible). Bytes, not a tolerance.
// Run: `bun test` here (brain-view beside this folder). BRAIN_MAP3D=<a saved GET /api/map3d body> adds the real brain.
import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import * as THREE from 'three';
import { conceptLinks, loadBrain, timeline } from '../../brain-view/brain-data.mjs';
import { layouts } from '../../brain-view/brain-layout.mjs';
import { createMotion } from '../../brain-view/brain-motion.mjs';
import { loadEngine } from '../engine.mjs';

const dir = new URL('..', import.meta.url).pathname;
const ENGINES = ['rust', 'zig'].filter((name) => existsSync(`${dir}brain_engine_${name}.wasm`));
const engine = async (name) => loadEngine(await Bun.file(`${dir}brain_engine_${name}.wasm`).arrayBuffer(), name);

function seeded(seed) { return () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648); }

// brain-view's synthetic brain (12 projects, one far larger, long-tailed concepts), with days and t0 as filesOf gives
function syntheticBrain(n) {
  const r = seeded(11), sizes = [0.45, 0.12, 0.09, 0.07, 0.06, 0.05, 0.05, 0.04, 0.03, 0.02, 0.01, 0.01];
  const files = Array.from({ length: n }, (_, i) => {
    let u = r(), k = 0;
    while (k < sizes.length - 1 && u > sizes[k]) u -= sizes[k++];
    const concepts = Array.from({ length: Math.floor(r() * 4) }, () => `c${Math.floor(200 * r() ** 3)}`);
    return { project: `org/project-${k}`, concepts, day: 20400 + Math.floor((i / n) * 300) };
  });
  files.forEach((f, i) => { f.t0 = f.day * 86400 - 7 * 3600 + (i % 97) * 600; });
  return files;
}

async function brains() {
  const out = [['synthetic 3,000 files', syntheticBrain(3000)]];
  if (process.env.BRAIN_MAP3D) {
    const { files } = await loadBrain(null, null, { data: async () => JSON.parse(await Bun.file(process.env.BRAIN_MAP3D).text()) });
    out.push([`real brain (${files.length.toLocaleString()} files)`, files]);
  }
  return out;
}

function firstDiff(a, b) {
  if (a.length !== b.length) return 0;
  const x = new Uint32Array(a.buffer, a.byteOffset, a.length), y = new Uint32Array(b.buffer, b.byteOffset, b.length);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return i;
  return -1;
}

for (const name of ENGINES) {
  test(`${name}: links and the whole layout = brain-view's JavaScript, byte for byte`, async () => {
    for (const [label, files] of await brains()) {
      const E = await engine(name), pairs = conceptLinks(files);
      expect(E.links(files)).toEqual(pairs);
      let t = performance.now(); const want = layouts(files, pairs, null); const js = performance.now() - t;
      const got = E.layouts(files, pairs);
      expect(firstDiff(got.all, want.all)).toBe(-1);
      expect(firstDiff(got.rooms, want.rooms)).toBe(-1);
      expect(got.all.centre).toEqual(want.all.centre);
      expect(got.islands).toEqual(want.islands);
      console.log(`${name} · ${label}: layout JS ${js.toFixed(1)} ms, ${name} ${got.timing.ms.toFixed(1)} ms`);
    }
  }, 300_000);

  test(`${name}: colours = brain-motion's loops (paint, time travel, tween), byte for byte`, async () => {
    const realNow = performance.now.bind(performance);
    for (const [, files] of await brains()) {
      const E = await engine(name), N = files.length, tl = timeline(files), B = E.buffers(N, tl.t0), r = seeded(5);
      const baseJS = Float32Array.from({ length: N * 3 }, () => r()), hide = new Set([2, 5]);
      B.base.set(baseJS);
      let clock = 1000, reduced = true, focus = null;
      performance.now = () => clock;
      const isOn = (i) => !hide.has(i % 9);
      const own = { kNow: new Float32Array(N), kFrom: new Float32Array(N), kTo: new Float32Array(N) };   // JS motion's arrays, reachable
      const make = (engineOn) => {
        const col = engineOn ? B.col : new Float32Array(N * 3), base = engineOn ? B.base : baseJS;
        const geo = new THREE.BufferGeometry(); geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
        geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3));   // the bolts read it
        const links = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ transparent: true }));
        const m = createMotion({ THREE, scene: new THREE.Scene(), geo, base, col, links, sprite: new THREE.Texture(), tl,
          reduced: () => reduced, zap: { style: {} }, isOn, focus: () => focus, replay: () => null, onTime: () => {},
          engine: engineOn ? E : null, bufs: engineOn ? B : own });
        m.setPairs([]);
        return { m, col };
      };
      const js = make(false), wa = make(true);
      E.syncOn(isOn);
      const same = () => expect(firstDiff(wa.col, js.col)).toBe(-1);
      for (const x of [js, wa]) x.m.paint();                                        // first paint: at once
      same();
      const cut = tl.sortedT0[Math.floor(N * 0.6)];
      for (const x of [js, wa]) x.m.travelTo(cut, 1);                              // first travel: at once, tween on
      same();
      // brightness drawn at random (paint() only ever writes a handful of values), then repainted at several cutoffs
      const bright = () => { const k = Float32Array.from({ length: N }, () => r() * 2.5); own.kNow.set(k); B.kNow.set(k); };
      for (const [q, tw] of [[0.1, 0], [0.5, 0.35], [0.93, 1]]) {
        bright(); reduced = true;
        for (const x of [js, wa]) x.m.travelTo(tl.sortedT0[Math.floor(N * q)] + 1800, tw);
        same();
      }
      reduced = false; focus = { set: new Set(Array.from({ length: 400 }, (_, i) => (i * 7) % N)), strong: new Set([3]) };
      bright();
      for (const x of [js, wa]) x.m.paint();                                        // eased over PAINT_MS, from random kNow
      for (const dt of [0, 90, 400, 700, 1100, 1400, 2000]) { clock = 1000 + dt; for (const x of [js, wa]) x.m.step(clock); same(); }
    }
    performance.now = realNow;
  }, 300_000);

  test(`${name}: pick = three.js raycast + the first visible point`, async () => {
    for (const [, files] of await brains()) {
      const E = await engine(name), N = files.length, pairs = conceptLinks(files), L = layouts(files, pairs, null);
      const tl = timeline(files), B = E.buffers(N, tl.t0), r = seeded(9);
      B.xyz.set(L.all);
      const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(L.all), 3));
      const pts = new THREE.Points(geo, new THREE.PointsMaterial()), ray = new THREE.Raycaster();
      ray.params.Points.threshold = N > 20000 ? 0.7 : 1.2;
      const hide = new Set([1, 4]), isOn = (i) => !hide.has(i % 7);
      E.syncOn(isOn);
      let hits = 0;
      for (let k = 0; k < 400; k++) {
        const at = Math.floor(r() * N), tCut = tl.sortedT0[Math.floor(r() * N)];
        const aim = new THREE.Vector3(L.all[at * 3] + r() - 0.5, L.all[at * 3 + 1] + r() - 0.5, L.all[at * 3 + 2] + r() - 0.5);
        const from = new THREE.Vector3(r() - 0.5, r() - 0.5, r() - 0.5).normalize().multiplyScalar(300);
        ray.set(from, aim.clone().sub(from).normalize());
        const want = ray.intersectObject(pts).find((h) => isOn(h.index) && files[h.index].t0 < tCut)?.index ?? -1;
        const got = E.pick(ray, pts, tCut)?.index ?? -1;
        expect(got).toBe(want);
        if (want >= 0) hits++;
      }
      expect(hits).toBeGreaterThan(50);   // the rays do land on points, not only on empty space
    }
  }, 300_000);
}

test('both engines are built', () => { expect(ENGINES).toEqual(['rust', 'zig']); });
