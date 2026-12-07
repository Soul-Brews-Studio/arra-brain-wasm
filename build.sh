#!/bin/sh
# Build both engines into the plugin folder (named in plugin.json ui[]):
#   rust/ -> brain_engine_rust.wasm   (rustup target add wasm32-unknown-unknown)
#   zig/  -> brain_engine_zig.wasm    (zig 0.16)
set -eu
cd "$(dirname "$0")"
export PATH="$HOME/.cargo/bin:$PATH"
T="${CARGO_TARGET_DIR:-${TMPDIR:-/tmp}/brain-engine-target}"
(cd rust && cargo build --release --target wasm32-unknown-unknown --target-dir "$T")
cp "$T/wasm32-unknown-unknown/release/brain_engine.wasm" brain_engine_rust.wasm
if [ -f zig/engine.zig ]; then
  (cd zig && zig build-exe engine.zig -target wasm32-freestanding -fno-entry -rdynamic -O ReleaseFast -fstrip -femit-bin=../brain_engine_zig.wasm)
fi
ls -l brain_engine_*.wasm
