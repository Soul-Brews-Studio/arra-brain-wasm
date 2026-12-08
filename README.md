# brain-wasm

Memory > **Brain WASM** for arra Studio: the Brain (brain-view) with its numbers in WebAssembly, built twice, in Rust
and in Zig. Same picture as the JavaScript Brain, byte for byte.

## Install

Install brain-view first (this plugin uses its UI and scene, `depends: ["brain-view"]`), then this one:

```
oracle_plugin_install  { "source": "Soul-Brews-Studio/arra-brain-view", "enable": true }
oracle_plugin_install  { "source": "Soul-Brews-Studio/arra-brain-wasm", "enable": true }
```

Or clone both into a plugin folder arra searches (`~/.arra/plugins/brain-view` and `~/.arra/plugins/brain-wasm`). No
restart needed: the Brain WASM tab appears in Memory. The two engine builds are committed, so no toolchain is needed
to run it.

## How it works

```
GET /api/map3d -> files (JS: strings, dates, groups) -> ids only -> ENGINE (one .wasm, Rust or Zig)
  links(c0, c1)          concept links                 once, at load
  layout(ids, links)     Combined + Separate xyz       once, at load
  paint(tCut, tw)        colour of every point         every frame while time or focus moves
  ease(e)                brightness tween              every frame while focus moves
  pick(ray, threshold)   the point under the mouse     on every pointer move
-> WASM memory (xyz, base, col, kNow/kFrom/kTo, t0, on) -> three.js reads it through typed-array views, no copy
```

- `brain-wasm.mjs` mounts brain-view's own `mountBrain(ctx, getEngine)` with this plugin's engine: one UI for both
  brains, so they cannot drift apart.
- `engine.mjs` keeps the strings in JS, passes ids, link pairs and rays, and makes the frame buffers once (nothing
  allocates after them, so the views stay valid).
- The engine imports the page's `Math.cos`, `sin`, `log`, `log1p`, `cbrt`: every browser's libm differs in the last
  bit, and these make the layout equal to the JS layout in all of them. The rest (mulberry32 RNG, sorts, forces,
  Kahan hypot, f64 sums with f32 stores) is written to match the JS step for step.
- No dependencies, no wasm-bindgen: `brain_engine_rust.wasm` 60,938 B, `brain_engine_zig.wasm` 49,854 B.

## Config

| key | default | |
|---|---|---|
| `engine` | `rust` | `rust` or `zig` (the same bytes either way) |
| `mode` | `project` | as brain-view: `project`, `concept` or `month` |
| `motion` | `true` | as brain-view |

## Performance

Chrome 158 on an M5 Max, median of several runs, `await brainBench()` on the Brain WASM page (bench.mjs). JS is
brain-view's code; the engine times include passing the data in and out.

| brain | step | JS | Rust | Zig |
|---|---|---|---|---|
| real, 10,322 files, 15,304 links | links | 1.2 ms | 1.5 ms | 1.3 ms |
| | layout | 32 ms | 18 ms (1.7x) | 20 ms (1.6x) |
| | paint, one frame | 0.025 ms | 0.015 ms (1.7x) | 0.015 ms (1.7x) |
| | pick, one move | 0.069 ms | 0.019 ms (3.7x) | 0.019 ms (3.7x) |
| synthetic, 100,000 files | layout | 119 ms | 55 ms (2.2x) | 86 ms (1.4x) |
| | pick, one move | 0.563 ms | 0.181 ms (3.1x) | 0.188 ms (3.0x) |

Where WebAssembly wins here: the pick (three.js's raycast allocates an object per hit; the engine allocates nothing)
and the layout (2x). Where it does not: links (string work stays in JS, the engine only sees ids) and paint (a
memory-bound loop V8 already runs well). On the real brain every step is already fast in JS; the engine is headroom
for bigger brains.

## Development

```
./build.sh               # rust/ -> brain_engine_rust.wasm (wasm32-unknown-unknown), zig/ -> brain_engine_zig.wasm (zig 0.16)
bun install && bun test  # tests/equiv.test.mjs: Rust = Zig = brain-view's JS, byte for byte
BRAIN_MAP3D=map3d.json bun test   # the same on a saved GET /api/map3d body
```

Or with [just](https://just.systems): `just build` (or `build-rust`, `build-zig`), `just test`, `just map3d` then
`just test-real`, `just engine zig`, `just size`. `just` lists them all. `ORACLE_URL` points the API recipes at a server
(default `http://localhost:47778`).

The tests compare links, both layouts, the colours (through brain-motion's own loops: paint, time travel, tween,
from random brightness) and the pick (400 rays against three.js's raycast). Mutants fail them: a Zig layout with one
force step less, a Rust tween in f32.
