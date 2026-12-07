// brain-wasm.mjs: Memory > Brain WASM (/map?view=brain-wasm). brain-view's brain on brain-wasm's engine: the page,
// the legend, the time machine and the three.js scene are brain-view's own modules (imported beside this one, so the
// two brains share one UI and cannot drift apart: plugin.json depends on brain-view); the numbers run in
// WebAssembly, the Rust or the Zig build (setting `engine`). Same bytes as the JS brain: tests/equiv.test.mjs.
import { mountBrain } from '../../brain-view/ui/brain.mjs';
import { loadEngine } from './engine.mjs';

function mount(ctx) {
  const name = ctx.options?.engine === 'zig' ? 'zig' : 'rust';
  const view = mountBrain(ctx, () => loadEngine(ctx.host.ui(`brain_engine_${name}.wasm`), name));
  // JS against Rust and Zig in this browser, from the console while the page is open: await brainBench()
  window.brainBench = (opts = {}) => import('./bench.mjs').then((m) => m.run({ THREE: ctx.THREE, host: ctx.host, ...opts }));
  return { ...view, dispose() { delete window.brainBench; view.dispose?.(); } };
}

export default { name: 'brain-wasm', mount };
