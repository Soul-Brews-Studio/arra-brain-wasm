# brain-wasm: Memory > Brain WASM for arra Studio (needs brain-view).  `just` lists the recipes.
# ORACLE_URL: the arra server (default http://localhost:47778).
oracle := env_var_or_default("ORACLE_URL", "http://localhost:47778")
export PATH := env_var("HOME") + "/.cargo/bin:" + env_var("PATH")
plugins := env_var_or_default("ARRA_PLUGINS", env_var("HOME") + "/.arra/plugins")

default:
    @just --list

# build both engines: rust/ -> brain_engine_rust.wasm, zig/ -> brain_engine_zig.wasm
build:
    ./build.sh

# only the Rust engine (rustup target add wasm32-unknown-unknown)
build-rust:
    cd rust && cargo build --release --target wasm32-unknown-unknown --target-dir "${TMPDIR:-/tmp}/brain-engine-target"
    cp "${TMPDIR:-/tmp}/brain-engine-target/wasm32-unknown-unknown/release/brain_engine.wasm" brain_engine_rust.wasm
    ls -l brain_engine_rust.wasm

# only the Zig engine (zig 0.16)
build-zig:
    cd zig && zig build-exe engine.zig -target wasm32-freestanding -fno-entry -rdynamic -O ReleaseFast -fstrip -femit-bin=../brain_engine_zig.wasm
    ls -l brain_engine_zig.wasm

# Rust = Zig = brain-view's JS, byte for byte (brain-view must sit beside this folder)
test:
    bun install --silent
    bun test

# the same on a real brain: a saved GET /api/map3d body (see `just map3d`)
test-real file="map3d.json":
    bun install --silent
    BRAIN_MAP3D={{file}} bun test

# save this server's map3d body for test-real
map3d out="map3d.json":
    curl -sL {{oracle}}/api/v1/map3d -o {{out}} && ls -l {{out}}

# syntax-check every page module
check:
    for f in *.mjs; do node --check "$f" || exit 1; done; echo "ok: $(ls *.mjs | wc -l | tr -d ' ') modules"

# switch the running engine: rust | zig
engine name:
    curl -sL -X POST {{oracle}}/api/plugins/catalog/brain-wasm -H 'content-type: application/json' -d '{"config":{"engine":"{{name}}"}}' -o /dev/null -w '%{http_code}\n'

# the benchmark runs in the browser, on the page itself
bench:
    @echo "open {{oracle}}/map?view=brain-wasm, then in the console:  await brainBench()"

# engine sizes
size:
    @ls -l brain_engine_*.wasm | awk '{print $5, $9}'

# copy this checkout into arra's plugin folder (a no-op when it already is that folder)
install:
    #!/usr/bin/env bash
    set -euo pipefail
    dest="{{plugins}}/brain-wasm"
    if [ "$(cd "$dest" 2>/dev/null && pwd -P)" = "$(pwd -P)" ]; then echo "already installed here: $dest"; exit 0; fi
    [ -d "{{plugins}}/brain-view" ] || echo "warning: brain-view is not in {{plugins}} (brain-wasm needs it)"
    mkdir -p "$dest"
    rsync -a --exclude .git --exclude node_modules --exclude 'rust/target' ./ "$dest/"
    echo "installed: $dest (arra picks it up without a restart)"
