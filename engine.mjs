// engine.mjs: brain-wasm's engine (brain_engine_rust.wasm or brain_engine_zig.wasm, the same exports) and the
// JavaScript around it. JS keeps the strings (projects, concepts) and hands the engine numbers: ids, link pairs,
// positions, brightness, a ray. The engine writes its answers into its own memory; three.js reads the frame
// buffers (positions, colours) straight from there through typed-array views, no copy.
//
// The page's Math.cos / sin / log / log1p / cbrt are the engine's imports, so its layout has the same bytes as
// brain-view's JavaScript in every browser (each engine's libm differs in the last bit). tests/equiv.test.mjs.
const MATH = { cos: Math.cos, sin: Math.sin, log: Math.log, log1p: Math.log1p, cbrt: Math.cbrt };

/** source: a URL (fetched, streamed) or the module's bytes. name: 'rust' | 'zig', shown as the layout engine. */
export async function loadEngine(source, name) {
  const { instance } = typeof source === 'string'
    ? await WebAssembly.instantiateStreaming(fetch(source), { env: MATH })
    : await WebAssembly.instantiate(source, { env: MATH });
  return createEngine(instance.exports, name);
}

export function createEngine(w, name) {
  const mem = () => w.memory.buffer;
  const put = (T, values) => { const b = Math.max(8, values.length * T.BYTES_PER_ELEMENT), p = w.alloc_bytes(b); new T(mem(), p, values.length).set(values); return [p, b]; };
  const take = (T, n) => { const b = Math.max(8, n * T.BYTES_PER_ELEMENT); return [w.alloc_bytes(b), b]; };
  const free = (...xs) => { for (const [p, b] of xs) w.free_bytes(p, b); };
  let B = null, inv = null, ray = null;
  const check = () => { if (B && w.memory.buffer !== B.buffer) throw new Error(`${name} engine: memory grew after the frame buffers were made`); };

  return {
    name,
    /** conceptLinks(files): each file to the newest earlier file sharing one of its first two concepts. */
    links(files) {
      const n = files.length, at = new Map();
      const id = (c) => (c === undefined ? -1 : at.has(c) ? at.get(c) : (at.set(c, at.size), at.size - 1));
      const a = put(Int32Array, Int32Array.from(files, (f) => id(f.concepts[0])));
      const b = put(Int32Array, Int32Array.from(files, (f) => (f.concepts.length > 1 ? id(f.concepts[1]) : -1)));
      const o = take(Uint32Array, n * 4), k = w.links(n, a[0], b[0], o[0]);
      const pairs = Array.from(new Uint32Array(mem(), o[0], k));
      free(a, b, o);
      return pairs;
    },
    /** layouts(files, pairs): the same { all, rooms, islands, projects, timing } as brain-layout.mjs. */
    layouts(files, pairs) {
      const n = files.length, t0 = performance.now(), names = [], pat = new Map(), cat = new Map();
      const proj = Uint32Array.from(files, (f) => { if (!pat.has(f.project)) { pat.set(f.project, names.length); names.push(f.project); } return pat.get(f.project); });
      const first = Int32Array.from(files, (f) => { const c = f.concepts[0] ?? ''; if (!cat.has(c)) cat.set(c, cat.size); return cat.get(c); });
      const pp = put(Uint32Array, proj), cc = put(Int32Array, first), lk = put(Uint32Array, pairs);
      const all = take(Float32Array, n * 3), rooms = take(Float32Array, n * 3), mid = take(Float64Array, 3), isl = take(Float64Array, Math.max(1, names.length) * 6);
      const np = w.layout(n, pp[0], cc[0], lk[0], pairs.length / 2, all[0], rooms[0], mid[0], isl[0]);
      const A = Float32Array.from(new Float32Array(mem(), all[0], n * 3)), R = Float32Array.from(new Float32Array(mem(), rooms[0], n * 3));
      A.centre = [...new Float64Array(mem(), mid[0], 3)];
      const I = new Float64Array(mem(), isl[0], np * 6), islands = [];
      for (let k = 0; k < np; k++) islands.push({ name: names[I[k * 6]], n: I[k * 6 + 1], c: [I[k * 6 + 2], I[k * 6 + 3], I[k * 6 + 4]], r: I[k * 6 + 5] });
      free(pp, cc, lk, all, rooms, mid, isl);
      return { all: A, rooms: R, islands, projects: np, timing: { ms: performance.now() - t0, engine: name } };
    },
    /** The frame buffers, allocated once after the layout: views on the engine's memory, valid while it does not grow
     *  (nothing allocates after this). xyz / base / col feed three.js; kNow / kFrom / kTo are brain-motion's. */
    buffers(n, t0) {
      const spec = [['xyz', Float32Array, n * 3], ['base', Float32Array, n * 3], ['col', Float32Array, n * 3], ['kNow', Float32Array, n],
        ['kFrom', Float32Array, n], ['kTo', Float32Array, n], ['t0', Float64Array, n], ['on', Uint8Array, n]];
      const ptr = Object.fromEntries(spec.map(([k, T, len]) => [k, w.alloc_bytes(Math.max(8, len * T.BYTES_PER_ELEMENT))]));
      const buffer = mem(), v = Object.fromEntries(spec.map(([k, T, len]) => [k, new T(buffer, ptr[k], len).fill(0)]));
      v.t0.set(t0); v.on.fill(1);
      B = { n, ptr, v, buffer };
      return v;
    },
    /** brain-motion applyK, into B.col. */
    paint(tCut, tw, focus, rest) { check(); w.paint(B.n, B.ptr.kNow, B.ptr.base, B.ptr.t0, B.ptr.col, tCut, tw, focus ? 1 : 0, rest); },
    /** kNow = kFrom + (kTo - kFrom) * e. */
    ease(e) { check(); w.ease(B.n, B.ptr.kFrom, B.ptr.kTo, B.ptr.kNow, e); },
    /** Which points the legend shows (isOn), for pick. */
    syncOn(isOn) { for (let i = 0; i < B.n; i++) B.v.on[i] = isOn(i) ? 1 : 0; },
    /** raycaster.intersectObject(points).find(visible): the ray made local as three.js makes it, then the engine. */
    pick(raycaster, points, tCut) {
      check();
      inv = (inv ?? points.matrixWorld.clone()).copy(points.matrixWorld).invert();
      ray = (ray ?? raycaster.ray.clone()).copy(raycaster.ray).applyMatrix4(inv);
      const o = ray.origin, d = ray.direction, wo = raycaster.ray.origin, s = points.scale;
      const threshold = raycaster.params.Points.threshold / ((s.x + s.y + s.z) / 3);
      const i = w.pick(B.n, B.ptr.xyz, B.ptr.on, B.ptr.t0, tCut, o.x, o.y, o.z, d.x, d.y, d.z, wo.x, wo.y, wo.z, threshold);
      return i >= 0 ? { index: i } : undefined;
    },
  };
}
