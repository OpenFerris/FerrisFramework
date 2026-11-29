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

# Build in a scratch directory and move the files into `pkg/` only after both
# features passed the export check: a failed or interrupted build must leave
# the previous pair intact instead of a form artifact without its exports.
build=$(mktemp -d "${TMPDIR:-/tmp}/ferris-desk-wasm.XXXXXX")
trap 'rm -rf -- "$build"' EXIT INT TERM

# Cargo may be pointed at another target directory through `CARGO_TARGET_DIR`
# or `.cargo/config.toml`. Ask Cargo for the resolved path and use it for both
# the build and wasm-bindgen; a hard-coded `target/` fails as soon as the
# environment changes.
target_dir=$(cargo metadata --format-version 1 --no-deps 2>/dev/null \
    | sed -n 's/.*"target_directory":"\([^"]*\)".*/\1/p' | head -n 1)
if [ -z "$target_dir" ]; then
    target_dir="$root/target"
fi

# Force this crate to recompile. A target directory shared with other
# containers/toolchains can otherwise serve a stale artifact compiled before a
# feature module (for example `form.rs`) existed, and the export check below is
# the first thing that notices.
touch "$root/ferris-desk-wasm/src/lib.rs"

for feature in form list; do
    case "$feature" in
        form) expected="form_open form_dispatch form_view form_close" ;;
        list) expected="list_open list_dispatch list_view list_close" ;;
    esac

    echo "==> ferris-desk-wasm ($feature)"
    cargo build --locked -p ferris-desk-wasm \
        --target wasm32-unknown-unknown \
        --target-dir "$target_dir" \
        --release \
        --no-default-features \
        --features "$feature"
    wasm-bindgen \
        --target web \
        --out-dir "$build" \
        --out-name "desk_$feature" \
        "$target_dir/wasm32-unknown-unknown/release/ferris_desk_wasm.wasm"

    artifact="$build/desk_$feature.js"
    if [ ! -f "$artifact" ]; then
        echo "error: wasm-bindgen did not write $artifact" >&2
        exit 1
    fi
    # The shell calls these by name; a file from the other feature (or from an
    # older core) would only fail later, inside `run*Effects`, with a JSON
    # error the missing-artifact screen cannot explain.
    for name in $expected; do
        if ! grep -q "export function $name" "$artifact"; then
            echo "error: $artifact does not export $name" >&2
            echo "       the '$feature' build of ferris-desk-wasm did not emit it;" >&2
            echo "       check its feature gate in ferris-desk-wasm/Cargo.toml" >&2
            echo "       if the checkout is current, remove the stale package" >&2
            echo "       artifacts and retry: touch ferris-desk-wasm/src/lib.rs" >&2
            exit 1
        fi
    done
done

mkdir -p "$root/pkg"
mv "$build"/desk_* "$root/pkg/"

echo "==> artifacts in $root/pkg"
ls -l "$root/pkg"
