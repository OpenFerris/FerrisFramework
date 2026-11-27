#!/bin/sh
# Build the wasm artifacts the Solid shell loads, one per Desk feature.
#
#   sh ferris-desk-web/scripts/build-wasm.sh
#
# Run inside the project container (it needs cargo, the wasm32 target and
# wasm-bindgen of the exact crate version). The output goes to the repository's
# `pkg/`, which the Vite dev server serves at `/pkg/` and the build copies to
# `dist/pkg/`. That directory is git-ignored on purpose: the artifacts are a
# build product, not source.
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
cd "$root"

for feature in form list; do
    echo "==> ferris-desk-wasm ($feature)"
    cargo build --locked -p ferris-desk-wasm \
        --target wasm32-unknown-unknown \
        --release \
        --no-default-features \
        --features "$feature"
    wasm-bindgen \
        --target web \
        --out-dir pkg \
        --out-name "desk_$feature" \
        target/wasm32-unknown-unknown/release/ferris_desk_wasm.wasm
done

echo "==> artifacts in $root/pkg"
ls -l "$root/pkg"
